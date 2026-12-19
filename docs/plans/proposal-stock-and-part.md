# Proposal: stock size and part size (the part frame)

Status: accepted (2026-12-18, user TG #1050; slices **PF**, questions **PFQ**; nothing built; [answers](#answers) TG #1053: PFQ3 (a) within one project, PFQ5 default Profile on the part's border, PFQ6 (b), the rest (a)); **building** since 2026-12-19: PF0, [PF1](#implementation-pf1) and [PF2](#implementation-pf2) done, PF3 next ([room](#room-pf0)) · Tracked as hardening [DF892](hardening.md#intake-user-feedback-goes-here) · Stage: 7 ([next.md](next.md)) · Builds on: [design.md § Part and stock](../modes/design.md#part-and-stock-v01), [split-parts.md](../modes/split-parts.md) (blanks, margins, the piece `offset`), [plan-v0.3.md § Open sides](../modes/plan-v0.3.md#open-sides-df61), [stock-model.md](../architecture/stock-model.md), [alignment.md § Frames](../modes/alignment.md#frames), [cut-state.md](../modes/cut-state.md) · Terms: [glossary.md](../glossary.md)

**Proposal, not a plan of record.** It separates the stock (the blank) from the part (a region reserved inside it), lets toolpaths use the waste between them, and lets several parts share one stock.

## The user's request

TG #1050 (2026-12-18):

> Introduce stock size vs part size separation. Current part size becomes the stock size and the new part size indicates an area inside the stock reserved for the part being designed.
>
> - Outside stock should be used when planning toolpaths. Can be cut into without restrictions. Outside of the stock (i.e. the part area?) treated like air (faster feed rate through in adaptive, I guess).
> - All (operations) coordinates are relative to the new part size. Resizing/repositioning it adjusts all operations.
> - Multiple parts inside one project can share one stock or use own stock.
> - When one stock is shared, all parts on it are actually one part (in the architecture), separated logically/visually, but can be planned together (or separately).

**Read as:** "outside stock" is the stock material outside the part's reserved area: the **waste** around the part. Toolpaths may cut it freely (entries, lead-ins, overshoot, adaptive moves). It is still material until it is cut; what is already cleared, and everything beyond the stock's own box, is air (faster feeds, as [air-cut trimming](../architecture/stock-model.md#air-cut-trimming-sm-13) already does).

## What exists today

| Concept               | Today                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stock = part size     | A part record (`parts/<id>.json`: `{ id, name, stock, generalTolerance?, operations[] }`) names one block stock snapshot; `part = stock − ∪ removals`. **Part zero** is the stock top's front-left corner; the stock is `0..L × 0..W × −T..0` ([design.md](../modes/design.md#part-and-stock-v01)). So the "part size" the user sees (Stock dialog, navigator "Stock: 120 × 80 × 18") _is_ the stock |
| Working area          | Named in Design's workflow step 2 and the glossary ("region of the stock a part's design is constrained to"), never built ("v0.1: the whole stock"). The part frame below is that working area                                                                                                                                                                                                       |
| Changing the stock    | DF95: `design.part.update { stock }` replaces the snapshot; operations keep their numbers; what no longer fits becomes findings, never refusals                                                                                                                                                                                                                                                      |
| Waste in Design       | Already a term: the offcut outside a through outline; DFM corner, tool-fit and reach checks skip cuts that lie only there ([DFM in waste](../modes/design-llm-first.md#dfm-in-waste)). Users today make the stock larger than the part and draw an outside profile                                                                                                                                   |
| Waste in Plan         | Only past the stock's edges: open sides of pockets and facings run off the stock (DF61), facing overshoot, the outline's slot, slot entries from outside the stock. Inside the stock, the plan treats everything the design does not remove as part                                                                                                                                                  |
| A part inside a blank | Split pieces (4a, 4c): a piece has its own blank (bounds + margin, or a library stock), sits centred in it with the surplus on top, and holds an `offset` from the source frame; its operations are mapped into the blank's frame                                                                                                                                                                    |
| Several parts         | S0: a project holds several parts, each with its own stock snapshot, shown one at a time. A plan plans one part (`plan.create { partId }`) and carries its own copy of it. "Several pieces on one sheet needs a plan holding several parts, which plans cannot today" ([split-parts.md § Nesting](../modes/split-parts.md#nesting))                                                                  |
| Clones                | Copies inside one part; the mirror reference defaults to the stock face's centre                                                                                                                                                                                                                                                                                                                     |
| Setups and work zero  | The setup frame is the stock's up face (front-left corner); the work zero defaults to that corner, `zero.at` moves it anywhere ([alignment.md](../modes/alignment.md#setup-work-zero-q61))                                                                                                                                                                                                           |
| Stock on the machine  | DF198 placement: where the stock sits on the travel; the cut extent is the part's outline + 5 mm clamped to the stock ([stock-placement.md](../modes/stock-placement.md))                                                                                                                                                                                                                            |
| Stock model           | The truth (tri-dexel/Z-dexel) and the conservative view cover the whole stock box in stock coordinates; off the stock is air; adaptive and air-cut trimming already feed faster through cleared material ([stock-model.md](../architecture/stock-model.md))                                                                                                                                          |
| Cut state             | Cut marks live on design operations; as-cut placement is frozen (DF250); one physical stock per part (Q199)                                                                                                                                                                                                                                                                                          |

## The proposed model

| Term                     | Meaning                                                                                                                                                                                                                                                    |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stock**                | The blank, as today: the Stock dialog's sizes and material, the library link, the snapshot. Today's sizes stay the stock's                                                                                                                                 |
| **Part frame**           | The region of the stock reserved for one part: a position and size inside the stock (`frame: { at: [x, y], size: [length, width] }`, from the stock top's front-left corner; quantities, so variables and formulas work). Absent = the whole stock (today) |
| **Part zero**            | Moves to the part frame's front-left top corner. Every operation coordinate, anchor, Clones reference, shape placement, text, mark, split line and the reference model are in the part frame                                                               |
| **Waste**                | The stock outside every part frame (plus, as today, the offcuts inside it). Material until cut; free to cut                                                                                                                                                |
| **Workpiece** (internal) | One stock with the parts on it: the "one part in the architecture". Not edited directly: a view built from the stock and every part's operations shifted by their frames, the way split pieces are mapped by their `offset`                                |

- **Moving a frame** moves its part: operations are stored relative to the frame, so nothing is rewritten. **Resizing** keeps what is placed from the front-left corner and moves what is anchored to another side or the centre (anchors, `part.*` formulas, Clones and mirror references), so "resizing adjusts all operations"; what no longer fits shows as findings, as after a stock change (DF95).
- **Own stock or shared.** A part either has its own stock (today, one workpiece per part) or sits on another part's stock. Parts on one stock are one workpiece: Design shows and edits each part in its own frame, and sees the others as neighbours; geometry, Plan, the stock model, export and Run see the workpiece, one body with every part's operations in stock coordinates, each operation keeping its part's name ("Pocket 1 · Lid").
- **Planned together or separately** ([PFQ7](#questions-for-the-user)): a plan takes all parts on the stock (one blank, one fixturing, passes shared across parts where safe, as PW8's sharing) or only some. The parts left out keep their frames as keep-outs; their cut operations are removed material via cut marks, as today.
- **Why a view and not one merged record:** every design, feature, Clones and shape tool already addresses `partId`; keeping the logical part as the record keeps those tools, their undo and their findings, and costs the agent API almost nothing. The "one part" is built where it matters, at the boundary to Plan, once ([PFQ3](#questions-for-the-user)).

## Design

- **Stock and part dialog** (today's Stock dialog): the stock's fields as today, then **Part** Length, Width and a position (Centred, or X/Y from the stock's front-left corner). A new part starts at the stock less a margin per side ([PFQ4](#questions-for-the-user)); an existing part has no frame, so its part is its stock.
- **New part on this stock…** in the part menu beside **New part…** (own stock); the menu groups parts under their shared stock.
- **Navigator line:** "Stock 140 × 100 × 18 · Part 120 × 80" (one line; "Stock 120 × 80 × 18" when the part is the whole stock).
- **Viewport:** the stock as today's blank, the waste tinted, the part frame outlined; neighbours on a shared stock as ghosts. In Top, the frame has move and resize handles (snap to the stock's edges and centre, the neighbours' edges); a drag is one undo step, as any field edit.
- **References:** `stock.top` and `stock.bottom` keep their meaning (the part spans the stock's thickness, [PFQ1](#questions-for-the-user)); the frame adds `part.side[0..3]` and `part.center` for side faces, anchors, band facings and Clones/mirror references. New items default to the part's; stored `stock.side[i]` references keep pointing at the stock's sides (identical when there is no frame).
- **Cut free** ([PFQ5](#questions-for-the-user)): a part whose frame is smaller than the stock and has no through outline (outside profile or cut-off) is not separated from the stock; info `notCutFree` with the fix "Add an outline" (an outside profile on the frame's rectangle, tabs by default). No outline is generated; only a new Profile operation's default position is the part's border (user, PFQ5).
- **Findings:** `partOutsideStock` (the frame leaves the stock), `outsidePart` (an operation's finished part lies outside its frame; its slot, lead-ins or waste-only cuts do not count), `partsOverlap` and `cutsOtherPart` (a cut, its slot or its tool reach enters another part's frame). All findings, never refusals, as DF95.
- **Cut marks:** a part with cut operations cannot be moved or resized on its stock (`model.invariant`, rule `frameCut`: "Lid is already cut on this stock: clear the cut marks to move it"); the material is where it was cut (DF250).

## Plan: the waste is usable

The workpiece view puts every operation in stock coordinates, so the stock model, claims, links and checks keep working as they do: they already cover the whole stock box. What changes is which material the generators may cut beyond the design's removal:

- **Open sides at the frame:** a pocket or facing side on the part frame's edge is open into the waste, as a side on the stock edge is today (DF61): the toolpath runs past it by the tool's reach. The waste there is real material: engagement, feeds and the material check read the stock model, never "air" unless it is cleared or beyond the stock.
- **Facing:** a whole-face facing faces the part frame plus its overshoot, not the whole stock (less time; the waste stays at the stock's height and links climb over it as over any uncut stock).
- **Entries and lead-ins:** pockets, profiles and adaptive clearing enter from the waste or from outside the stock where the region is open into it (a straight entry at level instead of a helix or ramp inside the part); an outline's lead-in and lead-out arcs lie in the waste.
- **Adaptive:** the cleared-area seed takes the stock edge and cleared waste as open; constant engagement is kept in the waste (it is material). Cleared waste and the outside of the stock are air: air feed as SM-13 and AC's air-cut trimming.
- **How much waste** ([PFQ6](#questions-for-the-user), user: (b)): all of it. Toolpaths may use and clear any waste on the stock (an adaptive may clear it as it goes), staying clear of other parts' frames, workholding and the waste that holds tabs.
- **Keep-outs:** other parts' frames, workholding items (the collision check that exists; clamps and screws sit in the waste) and the waste that holds tabs and onion skin. Without a workholding model, the reach band is the limit (as open sides and facing overshoot assume today).
- **Plans of several parts:** plan operations are grouped by part in the navigator; pass order and sharing work across parts; the program header names the parts ("Lid, Base on Plywood 600 × 400 × 18").

## Run

- The setup frame stays the stock's: workholding, DF198 placement, alignment points and the stock model are physical and stay on the stock.
- **Work zero** ([PFQ2](#questions-for-the-user)): the default stays the stock corner (a touchable edge). New: **Part corner** as a zero that follows the frame (`zero: { part: partId, corner }`), offered in the inspector and the setup-change prompt; a part corner inside uncut stock is touched off by the stock corner plus the frame's position, so Run shows both.
- The setup picture and Run's stock outline draw the part frames on the stock.

## Files (pre-alpha)

Recommended ([PFQ3](#questions-for-the-user) (a)), additive, **no project is reset**:

- `parts/<id>.json` gains `frame?` (absent = the whole stock) and `workpiece?` (a shared stock). A part on a shared stock has no `stock` of its own; `workpieces/<id>.json { id, name?, stock }` holds it. A part with its own `stock` and no `workpiece` is today's file.
- Every existing project (the user's 40_clamp, enclosure, lid, jewellery box, …) loads unchanged as parts on their own stock with no frame: the part is its stock, operations, plans and goldens byte-identical. No `schemaVersion` bump, no migration ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)).
- Not recommended, [PFQ3](#questions-for-the-user) (b): one part record holding several areas. Its files are incompatible: every existing project would be reset after the user confirms (their designs and plans lost), and every operation tool would need an area argument.

## Agent API

`tools/list` has about 240 characters free (119,760 of 120,000 after FR8, [proposal-fits-and-repeats.md § Room](proposal-fits-and-repeats.md#room-in-toolslist)). Needed, about 450:

| Change                                                              | Estimate | Slice |
| ------------------------------------------------------------------- | -------- | ----- |
| `design.part.add` / `update`: `frame: { at?, size? } \| null`       | ≈ 150    | PF1   |
| `design.part.add { onStockOf: partId }` (a part on another's stock) | ≈ 80     | PF5   |
| `plan.create { parts?: 'all' \| partId[] }`                         | ≈ 90     | PF6   |
| `plan.setup.update`'s `zero` gains `{ part, corner }`               | ≈ 70     | PF4   |
| `part.*` in the reference/formula texts                             | ≈ 60     | PF1   |

PF0 makes room first (≥ 600 freed, no tool, argument or validation removed), as FR7 and FR8 did. Outputs (`design.part.get`: `frame`, `workpiece`, the neighbours; `plan.get`: each operation's `part`) are not in `tools/list`. In code mode nothing else changes.

### Room (PF0)

Built 2026-12-19. Measured first: 119,961 of 120,000 (39 free; the count had grown since FR8). `plan_workholding_set` lists `items` with every field and a short text that points to `dfyom://schema/plan.workholding.set` for each kind's fields, meanings and defaults (the full schema keeps them; refusals name a kind's fields); `design_pattern_add`'s heatsink recipe moved to the primer. **119,273** (−688), 727 free. No tool, argument, default or validation removed ([log](../architecture/llm-api.md#implementation-task-310)).

### Implementation (PF1)

Built 2026-12-19, decisions taken by delegation (the developer's brief: core, shared and the agent API; no Design UI):

- **Record:** `parts/<id>.json` gains `frame?: { size: [length, width], at?: [x, y] }` (quantities, from the stock top's front-left corner; formulas over project variables). Absent `at` = centred in the stock (it follows a stock change); absent `frame` = the whole stock, as every existing file. No `schemaVersion` bump, no migration. A plan's design copy carries the frame with the part.
- **A new part has no frame.** `design.part.add` without `frame` makes today's part (the agent API, tests and goldens unchanged); [PFQ4](#questions-for-the-user)'s 5 mm margin is the Stock and part dialog's proposal in PF2.
- **Part zero** is the frame's front-left top corner: every stored position (shape centres, hole centres, Line points and `within`, a chamfer's source edge) is in the frame. Depths and levels do not change (the frame spans the stock's thickness, PFQ1).
- **The workpiece view** (`src/core/design/workpiece.ts`): the part's operations moved into stock coordinates, each by its face's shift (the frame's face corner minus the stock's, per [face frame](../modes/design-v0.2.md#face-frame); the bottom's `v` runs to the front, so it shifts by `W − y − width`). Built once where geometry is made (`toGeometryInput`, `cutOperationGeometry`, the DFM checks), so the evaluation, Plan (its copy), the stock model, the toolpaths and the export all see stock coordinates. **Without a frame the view is the part itself** (the same object): geometry inputs, toolpaths and programs are byte-identical, and every golden is unchanged.
- **Tied to the stock, not moved:** a whole-face facing, a band facing (from a stock edge), a chamfer on a stock edge, and anything on a user plane (a tilted stock face is fixed to the stock; a framed part's plane operations keep the plane's frame, [DF909](hardening.md#intake-user-feedback-goes-here)).
- **Features fill the part:** a feature's expansion (patterns and engravings over "the face", text, joints, Clones mirror lines "about the centre") sees the part's box (the frame's size, the stock's thickness) as its stock, so a pattern without a boundary fills the part face and a mirror defaults to the part's centre.
- **References:** formulas read `part.side[0..3].x|y` (0 front, 1 right, 2 back, 3 left; part frame: `part.side[1].x` is the frame's length) and `part.center.x|y`. Every other `.x`/`.y` coordinate (`stock.side[1].x`, a side floor) is read in the part frame too, so `stock.side[1].x` is the stock's right face as seen from part zero (L − x). Without a frame the values are today's. As face targets (`on`) only the stock's faces exist; `part.side` as an `on` face is not built (nothing exists there until the part is cut free).
- **Moving or resizing the frame** (`design.part.update { frame }`) writes no operation position; formulas that read `part.*` or an `.x`/`.y` coordinate are evaluated again, features expand again (one undo step). So a move carries every operation, a resize keeps what is placed from part zero and moves what is anchored to another side or the centre by formula, a Clones mirror about the centre and the features that fill the part. What no longer fits shows as findings (DF95).
- **Cut marks:** a part with already-cut operations refuses a frame change (`model.invariant`, rule `frameCut`, "… is already cut on this stock: clear the cut marks to move it").
- **Findings** (DFM, never refusals): `dfm.partOutsideStock` (warning; the frame leaves the stock; on the part), `dfm.outsidePart` (warning; an operation's outline lies partly outside the frame: a cut wholly in the waste, a profile's slot, a whole-face or band facing and chamfers do not count) and `dfm.notCutFree` (info; a frame smaller than the stock with no through outside profile or cut-off Line; `params.fix: 'addOutline'`: add an outside profile on the frame's rectangle, tabs by default). `operation` of the part findings is the part id.
- **Agent API:** `design.part.update { frame: { size?, at? } | null }` (`at: null` centres it; `null` removes the frame); `design.part.add` takes `frame` too (listed as a sketch of update's). `design.part.get` returns `frame` (output). Operation results' `placed` stays in the part frame. The primer's frame line names part zero at the frame and the `part.*` references. `tools/list`: 119,273 → 119,643 (+370; [log](../architecture/llm-api.md)).
- **Plan, Run, export:** nothing else changes in PF1: the setup frame and the work zero stay on the stock corner (PFQ2), so a framed part's program is its operations at their stock positions.
- **Tests:** `workpiece.test.ts` (face shifts on all six faces, the view of each operation kind, no frame → the same object); `frame.test.ts` (commands, references, the follow on move and resize, `frameCut`, the findings); `frame-toolpaths.test.ts` (a part planned, generated and exported at one frame position, then with the frame moved by (dx, dy): every move and every program coordinate moved by exactly (dx, dy)); the existing goldens unchanged. The program comparison leaves out the Z touch-off spot before a tool change (DF69): it is a spot of the uncut stock top, so it may land elsewhere; toolpath moves agree within the 2D kernel's 1e-7 mm grid.
- **Left open:** [DF909](hardening.md#intake-user-feedback-goes-here) (plane operations, band facings and stock-edge chamfers stay on the stock).

### Implementation (PF2)

Built 2026-12-19, decisions taken by delegation (the developer's brief: the Design UI; [ui.md § Stock dialog](../conventions/ui.md#stock-dialog-df11df13) and [§ Part frame (PF2)](../conventions/ui.md#part-frame-pf2) hold the UI):

- **Stock dialog:** a **Part** group (length, width, Centred / At corner, the corner). A new part made in the dialog gets [PFQ4](#questions-for-the-user)'s margin, 5 mm per side (0.2″ in inch), centred; a stock under four margins on a side starts as the whole stock. `design.part.add` without `frame` still makes today's part, so the agent API, the fixtures and the goldens of files without a frame are unchanged. A part with cut operations shows its frame read-only (`frameCut`).
- **Navigator:** the read-out adds the part's size, "Stock: 140 × 100 × 18 · Part 120 × 80 · Birch" (none without a frame).
- **3D view:** the frame's outline, the waste tint (the mesh outside the frame toward the background, a shader on the part's material: the mesh stays the workpiece) and, in a top view with the part itself selected, the grips: a move and eight resize grips, snapped to the stock's edges and centre, else to the grid; one `design.part.update` per drag. Not drawn in a split view or a run preview; the Plan, Run and Simulation views draw no frame yet (PF3).
- **Overlays:** every Design overlay drawn from stored positions is moved into the workpiece by the face's shift (the part's surface table registers its frame: `registerFrame`, `src/renderer/src/modes/design/part-frame.ts`; `surfaceFace` applies it); what comes from the evaluated geometry or a finding is in stock coordinates already (`OperationFace.stockFrame`). The coordinate readout's part frame starts at part zero (`CoordinateContext.partZero`).
- **Stock-tied operations ([DF909](hardening.md#intake-user-feedback-goes-here)):** decided to stay on the stock: a whole-face or band facing and a chamfer on a stock edge machine the block (its top, its edges), not the part, so they keep their places when the frame moves, and Design draws them on the stock. Operations on a user plane stay on the stock until PF3 decides how a plane relates to the frame (DF909 stays open for planes).
- **Not built:** PFQ5's default Profile on the part's border (a new Profile still starts where it did; with the PF5 fix `addOutline`); the Reference model still sits on the stock corner; handles do not show in a split view.
- **Tests:** `part-frame.test.ts` (each operation's outline, marker and anchor on a framed part equal the workpiece's; stock-tied facings and stock edges on the stock; no frame: the same frames; the read-out; the new part's size; the drag's command), `frame-drag.test.ts` (move and resize snaps, grid, no crossing), `coordinates.test.ts` (part zero), `PartFrame.test.tsx` (the dialog, the read-out, the Scene's frame, the handles only for the part, a drag's commit, `frameCut`; axe), `Design.test.tsx` (a new part's frame, the Tab order); hidden e2e `e2e/part-frame.e2e.ts` (shrink the part in the dialog, drag it in a top view, the operations follow).

## Risks

- **Part zero = stock corner is assumed in many places** (geometry input, face frames, anchors, Clones and mirror references, band facings "from the stock edge", edge breaks on stock corners, open sides, outline cut extent, tiling layout, deviation reference maps, reference model, DF198 cut extent, workholding's and alignment's "stock corner"). Mitigation: Design-side items move to the frame in PF1 with a list checked in review; Plan gets stock coordinates from one mapping (the workpiece view), as split pieces do; guard: no frame → goldens, cut maps and programs byte-identical; a frame moved by (dx, dy) → every toolpath moved by exactly (dx, dy).
- **Waste is material.** Treating it as air would plunge at full feed into wood or aluminium. The stock model decides air; the reach band limits use.
- **The waste holds the part.** Free cutting could free tabs or onion skin early, or hit clamps: keep-outs above; the slow e2e cuts a framed part with tabs on the virtual machine and checks the held regions.
- **Moving a cut part:** refused (`frameCut`); clearing marks is the existing path for a new blank.
- **Plans of several parts** are longer, and one failure stops all of them; plan time and the plan's copy grow with parts. Measured in PF6 against the worker budgets.
- **Two offset mechanisms** (split pieces' `offset` and frames) until pieces use frames (PF8).
- **The budget:** PF0 must land before PF1.

## Slices

Order: PF0 → PF1 → PF2 → PF3 → PF4 → PF5 → PF6 → PF7; PF8 later.

| Slice | What                                                                                                                                                                                          | Done when                                                                                                                                                                      |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PF0   | Room in `tools/list` (≥ 600 chars)                                                                                                                                                            | Measured; no tool, arg or validation removed                                                                                                                                   |
| PF1   | `frame` on the part; part zero at its corner; `part.side`, `part.center`; the workpiece view feeding geometry, Plan and export; findings `partOutsideStock`, `outsidePart`, `notCutFree`; API | Core: no frame → goldens byte-identical; a moved frame → toolpaths shifted exactly; a resized frame moves anchored items only; glossary (part frame, workpiece)                |
| PF2   | Design UI: Stock and part dialog, navigator line, frame drawing and handles, waste tint                                                                                                       | Component tests with axe; hidden e2e: shrink the part, drag it, the operations follow                                                                                          |
| PF3   | Plan uses the waste: open sides at the frame, facing on the frame, entries and lead-ins from the waste, the reach band, keep-outs                                                             | Oracles: nothing cut in the part beyond the design's removal; waste cuts within the band; no rapid into waste material; time and air feed on the reference parts, before/after |
| PF4   | Run: the Part corner zero, frames in the setup picture and stock outline                                                                                                                      | Hidden e2e on the virtual machine: zero on the part corner, the program matches                                                                                                |
| PF5   | Shared stock: `workpieces` record, New part on this stock…, part menu grouping, neighbours in the viewport, `partsOverlap`, `cutsOtherPart`                                                   | Two parts on one sheet: geometry of the workpiece equals both parts at their frames; findings on overlap                                                                       |
| PF6   | Planning together or separately: `plan.create { parts }`, operations grouped by part, sharing across parts, keep-outs of parts left out, cut marks across plans                               | Hidden e2e: two parts planned together, exported, run on the virtual machine; then one planned alone with the other marked cut                                                 |
| PF7   | Adaptive and the stock model: entries from the waste and from outside, air feed through cleared waste                                                                                         | Air feed and time on the reference parts; engagement oracle clean                                                                                                              |
| PF8   | Later: a thinner part in the stock (Z of the frame, surplus as split 4c); split pieces as framed parts; several pieces nested on one sheet; moving a part between stocks                      | Their own docs first                                                                                                                                                           |

## Questions for the user

| #    | Question                         | Options (recommended first)                                                                                                                                                                                                                                                                                        |
| ---- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PFQ1 | The part frame in Z              | (a) X and Y only now: the part spans the stock's thickness; a thinner part (surplus on top, as split blanks) later in PF8; (b) a full 3D box now                                                                                                                                                                   |
| PFQ2 | Default work zero in Run         | (a) the stock corner as today (touchable); **Part corner** offered as a zero that follows the frame; (b) the part corner by default                                                                                                                                                                                |
| PFQ3 | A shared stock in the file       | (a) parts stay records, each with its frame; a shared stock is a small `workpieces` record they point at; Plan builds one workpiece from them: existing projects load unchanged; (b) one part record holding several areas: literal "one part", but existing projects reset and every operation tool needs an area |
| PFQ4 | Part size of a new part          | (a) the stock less 5 mm per side, centred (as split blanks); existing parts keep the whole stock; (b) equal to the stock until you shrink it                                                                                                                                                                       |
| PFQ5 | Cutting a framed part free       | (a) no automatic outline: `notCutFree` with a fix that adds an outside profile on the frame; (b) a generated outline whenever the frame is smaller than the stock                                                                                                                                                  |
| PFQ6 | How much waste toolpaths may use | (a) a band of the tool's reach around the part's cuts (entries, lead-ins, open sides, overshoot); clearing more is an explicit operation; (b) all of it (an adaptive may clear any waste if that is shorter)                                                                                                       |
| PFQ7 | Plans on a shared stock          | (a) together by default (one plan for every part on the stock), **only this part** on choice; (b) separately by default                                                                                                                                                                                            |

### Answers

User, TG #1053 (2026-12-18):

- **PFQ3:** (a), and a stock is shared only inside one project.
- **PFQ5:** no generated outline. A new Profile operation's default position is the part's border.
- **PFQ6:** (b), all of the waste.
- **PFQ1, PFQ2, PFQ4, PFQ7:** (a), taken as recommended.

## Out of scope

Nesting parts automatically onto a sheet, non-rectangular frames, rotated parts on a stock, a frame per setup, and changes to DF198 placement, tiling or the stock model's kernels (they already work in stock coordinates).
