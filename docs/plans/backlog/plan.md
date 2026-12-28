# Backlog details: Plan

Status: accepted · The list with title, severity and gate: [hardening.md](../hardening.md#plan) · Rules: [Add a row](../hardening.md#add-a-row), [Finish a row](../hardening.md#finish-a-row)

Cause, cases and recommendation of each open item, sorted by id: setups, passes, findings, export and the Plan view. Do not link here from other docs: a finished item leaves this file.

## Items

### DF146

Look at clone groups in the installed app.

Before: [log](../archive/log-2026-11.md#df146-part).

### DF184

Tiling: the first real tiled cut (jewellery box)

Before: [log](../archive/log-2026-12.md#df184-part).

### DF198

Bed holes BH9: the pattern measured, a plan placed from holes, bolted and cut

Before: [log](../archive/log-2026-12.md#df198-part).

### DF259

Look at the clipped facing in the installed app.

Before: [log](../archive/log-2026-12.md#df259-part).

### DF281

A part as a fixture for another part; needs a doc

Before: [log](../archive/log-2026-12.md#df281-part).

### DF892

User TG #1050 (2026-12-18): separate the stock size from the part size: today's size becomes the stock, the part a frame reserved inside it; operations relative to the frame (moving or resizing it carries them); toolpaths may use the waste around the part; several parts may share one stock (one workpiece, planned together or separately) or have their own. [Proposal](../proposal-stock-and-part.md) (accepted 2026-12-18, PF0–PF8; PFQ answered TG #1053)

### DF920

Found with [U9 batch 2](../../research/2026-12-19-design-review-plan-revamp.md) (F13, S3): a finding's subject is link-styled text ("Pocket 1" dotted underline, "4 operations ›") in the plan's, an operation's and the status bar's lists, against ui.md decision 29 (a desktop app). Option: a quiet subject button or chip that selects, as a navigator row

### DF923

Found with [U9 batch 2](../../research/2026-12-19-design-review-plan-revamp.md) (F16, S4): the Simulation panel's Show group is a column of ten switches, six on by default: the most accent in the window, and Workholding is below the fold at 900 px. Option: a compact two-column checklist, or the less used switches under More

### DF924

Found with [U9 batch 2](../../research/2026-12-19-design-review-plan-revamp.md) (F17, S3): the 24 rem property grid clips labels and values ("Rotation on th…", "Clearance hei…", "Stock to leave…", "Auto (ball, about…"), and More lists six names over two lines. As designed (the tooltip names them), but now the inspector's usual look; look at shorter labels or a wider default inspector on a wide screen

### DF927

Left from PF6 ([proposal](../proposal-stock-and-part.md#implementation-pf6), 2026-12-19): in a plan of several parts a part's run marks become hand marks, so a run-marked unit changed since is planned whole, not its difference (C4); a part with an id number ≥ 10000 is not planned together (`idRange`). Left by DF930 (each part keeps its own run marks): carrying them needs the as-cut runs moved to stock coordinates and renamed, and fingerprints and contexts taken again on the merged part

### DF928

Left from PF6 (2026-12-19): a plan of several parts lists its operations in one machining order (tools shared), each named with its part ("Pocket 1 · Lid"); the navigator has no per-part filter or grouping. Add a part filter (show one part's operations, highlight its frame) if dogfooding asks for it

### DF929

Left from PF6 ([proposal](../proposal-stock-and-part.md#implementation-pf6), 2026-12-19): a reference is not compared with a plan of several parts (`design.reference.compare { source: plan }` and Simulation colours refuse it, `otherPart`; the Deviation panel offers no reference): its simulated cut is in stock coordinates. Compare the part's region of it, moved into its frame

### DF967

Found with DF945 TS2 (2026-12-19): Design and Plan disagree about a 33 mm deep hole: Design says no drill in the library reaches it, Plan picks the Flat 4 to bore it, with a `shankRub` warning (since DF945 a bore deeper than the flutes is no `reach` error). Recommended: one rule for both: Design also names the end mill that bores it, with the same warning.

### DF973

Found with DF942 (2026-12-20): Plan's corner warning of named shapes and relieved rectangles (`shapeToolFindings`, `plan/shape-checks.ts`) knows the stock's edge only: a sharp corner on a part frame side that opens into the waste is warned about though it is cut. Give it `planPocketOpening`'s sides. A false warning, blocks nothing.

### DF1100

Found with DF1010 (2026-12-21): in wood and plastic the "Finishing pass rubs" finding ignores a speed or feed entered on the finishing pass itself, so it stays after a lower speed is entered there (metal judges it at the entered values). Recommended: the same check for every material (`rubbingAsEntered` in `plan/feeds.ts`).

### DF1239

Left from DF1187: a finalized or in-use plan is read-only, so its passes can only be marked after stepping the plan back or in a duplicate; clearing all marks works there since DF1238; and after a run Run's list shows the record's rows, which have no Mark as cut. Recommended: allow the mark, as the only edit, in a finalized plan; decide with the run record.

### DF1240

Left from DF1187: skin and laser passes, passes of a tiled setup, and one of several passes cut as one toolpath (Clearing without Walls, with the same tool) cannot be marked. Recommended: build one only when a real cut needs it.

### DF1250

Left from DF1160 (2026-12-23): Plan's tool list and its tool-change count (`tool-runs.ts`) still hold the run of a pass that cuts nothing, which the program leaves out; and a clearing that cuts nothing because a roughing pass took it all, cut apart from its walls, still writes its header line (it is its operation's first pass, which holds the tool's number)

Doc: [sloped-floor.md](../../modes/sloped-floor.md#walls-only-at-walls-df1152)

### DF1323

Coordinator, 2026-12-23: should the slower-than-offset note (DF1279) say that a higher load would beat offset? Measured with the 3020 and the 1/4" 1F in aluminium: where the note shows, 100 % only draws level (0.96–1.30 × offset's time) and 80 % is slower; ordinary pockets, which have no note, take half the time at 100 %. Comparing would generate the pass once more (1–19 s). Recommended: nothing in the note; after the test cut (DF1044) the highest clean load becomes the machine's start.

Doc: [Adaptive](../proposal-adaptive-clearing.md#a-higher-load-instead-df1323)

### DF1369

Found with DF1356 (2026-12-24): in Plan a long **Z from** text ("Facing 1 floor · −0.35 mm") of a pass with its own tool runs a few pixels past the inspector's right edge

### DF1400

Found with DF1374 (2026-12-24): the touch-off spot of a pass with its own tool cannot be chosen in a later tile (no place to store it); Z from follows tile 1, the spot is worked out per tile and shown read-only.

Doc: [tiling.md](../../modes/tiling.md)

### DF1401

Found with DF1374 (2026-12-24): "In process" in Plan's 3D view drew what is not cut as cut. Built 2026-12-24: an operation is cut up to the boundaries of the tiles in the step, and a whole region no tool of the step goes to is left. Checked in the app the same day; found and fixed: the picture stayed when the tool changed and no finding did. **Left:** necks and corners narrower than the tool, and the tiles of a tilted setup, still look cut. Display only; Simulation shows the real cut.

Doc: [proposal-part-at-step.md](../proposal-part-at-step.md#what-the-tools-do-not-cut-df1401)

### DF1441

`partGeometry` gets no tool snapshots in a plan, so the evaluated part has a 60° groove whatever V-bit the design chose. The overcut check allows for it (`grooveGive`); Metrics and the preview show the wrong width. Recommended: pass the snapshots, then remove the allowance.

Doc: [stock-model.md](../../architecture/stock-model.md#overcut-check)

### DF1443

It runs without evaluations, so the overcut check has no part to compare with. The export of the result does check.

Doc: [stock-model.md](../../architecture/stock-model.md#overcut-check)

### DF1447

Follow-up of alpha SF4 (2026-12-26): entered values over twice the suggestion warn, but the peck depth has no sourced limit to compare with. Recommended: find one per material first.

Doc: [feeds-speeds.md](../../architecture/feeds-speeds.md#entered-values-far-above-the-suggestion-sf4)

### DF1456

Side-face cuts and region facings; the piece's plan does not say it. Found with alpha SL4 (2026-12-26).

Doc: [split-parts.md](../../modes/split-parts.md#what-cannot-be-split-yet)

### DF1466

Found with DF1440 (2026-12-26), with a 12 mm tool: the end of the profile's lead can reach the mark's place in the overlap.

Doc: [tiling.md](../../modes/tiling.md)

### DF1469

Found with DF1462 (2026-12-26). A cut up to one slot width inside the frame of a left-out part is not refused in Plan (Design warns), and a wide waste cut that both parts draw is refused though it is right. The plan would have to keep the outline of the part: a format change, so not before the alpha format is settled.

Doc: [proposal-stock-and-part.md](../proposal-stock-and-part.md#a-cut-on-a-face-into-another-part-df1462)

### DF1471

Found with UXP3 (2026-12-26). The warning asks for tabs, which are set in Design; a button that opens the Hold group of the outline there would save the search.

Doc: [workholding.md](../../modes/workholding.md#held-pieces-and-screws-in-the-part-w5)

### DF1515

It could use `src/renderer/src/state/held-toolpaths.ts` (DF1502).

### DF1540

They still need entered values or a preset (`feeds.noData`); drills got data with UXP1 (2026-12-27).

### DF1546

Rest of DF1501 (2026-12-27): 1.08 s, before 1.50 s. Later selections take 0.35 to 0.40 s, of which the 3D view about 125 ms and the part's colours about 50 ms.

### DF1550

Found with DF1533 (2026-12-27): any change of the plan ends Optimize, also one that changes no cut.

### DF1553

A plain layer joint on an outline that reaches past the block stopped the export with a travel collision. Found 2026-12-27 with the concept table; the cause is not looked into.

### DF1560

TP5 only offers it: 10 % faster on a honeycomb 4 mm deep, 13 % at 8 mm. As a default only after a test cut.

### DF1567

Left from DF1532 (2026-12-27): V-blocks or a vise, and turning it for a second side.

### DF1568

Left from DF1532 (2026-12-27): Split and Export look available, icons and the L × W × T column show a block, Fit to stock uses the box, Metrics can show a negative leftover, no warning for a cut on the slope of the bar.

### DF1597

A 6 mm two-flute end mill on a 24000 rpm spindle gets 7874 or 11811 rpm (rule DF56): where the feed limit holds, the speed is lowered to keep the slotting chip. Routers usually cut plywood at 16000 to 24000 rpm. A change alters programs, so check it against sources and the real cuts first. Sources and a recommendation (at least half the top speed, chip ≥ 0.04 mm): [research note](../../research/2026-12-28-sheet-goods-speed.md); not decided.

**Decided 2026-12-28: no change yet.** The maker charts disagree (0.079 against 0.127 mm per tooth), stalling is a weak argument on a VFD spindle, and more speed costs tool life. A test cut decides: 6 mm two-flute, plywood, 2000 mm/min, at 7900, 12000 and 16000 rpm. If the faster cut is as clean, take the floor of half the top speed from the report.

### DF1602

It could open beside the field where there is room (seen in the first trial run, DF1596).

### DF1609

The app does not propose larger stock or another place of the part, and does not mention that screws 3 mm from a corner can split hardwood. Found 2026-12-28 in the trial run of a two-sided part.

### DF1625

`pattern.perf`: 36 s against a limit of 10 s. It was 66 to 69 s until 2026-12-28, when the links and the point tests stopped looking at every cell (`nearIn` in `box-grid.ts`). The rest is spread: region differences of the rest material check, the material check, the feeds by engagement, copies to the worker.

### DF1635

"Slope left stepped" offers "Add slope finish". With no fitting tool in the library the pass has "No toolpath", but the warning is gone, the toolpaths count as up to date and the export says nothing: stairs up to 2.1 mm too high, 8.05 instead of 10 mm deep. Found 2026-12-28 in the trial run of a sloped part and a split shelf.

### DF1636

The last millimetres before the back wall stay 0.9 to 1.9 mm high, about 3 mm wide (more with a ball or a steeper slope). Neither plan nor export says so. Found 2026-12-28 in the trial run of a sloped part and a split shelf.

### DF1637

With a piece of a split part open in Design, Plan shows the plan of the whole part; its programs were exported twice by mistake. A plan of a piece is made only in the menu, "New plan for". Found 2026-12-28 in the trial run of a sloped part and a split shelf.

### DF1638

"Past the X travel" names neither tiling nor Split. The export failed with "The tool or the cutting values do not fit this operation", the wrong reason. Found 2026-12-28 in the trial run of a sloped part and a split shelf.

### DF1640

A tab stands on the joint line in both pieces, after a hole was moved also on a key and in a socket, where it can hardly be trimmed. "Tabs cut away" is said in Design only. Found 2026-12-28 in the trial run of a sloped part and a split shelf.

### DF1641

The button should switch the pass on. Found 2026-12-28 in the trial run of a sloped part and a split shelf.

### U6

Defaults reviewed against the first real cuts: pocket `finishStepdown`, tab height, wood feeds (F9 `u`, `kPlunge`), chamfer feeds F10

Follow-up F14, v0.1 2.12, v0.4 C1; after X0 · the first real cut (aluminium) reworked the metal feeds (DF131); wood feeds, `finishStepdown`, tab height and chamfer feeds wait for a wood cut

### U7

Lid tool runs: a second Flat 6 run (D44) costs a manual tool change on a real machine; revisit the order rule

v0.4 X2; only if the user minds

### KI3

No in-process stock; plan-only edits lost on rebuild; plan scene ghost of the current part (v0.2)

Backlog

### KI7

Export estimate 9–16 % under the virtual run (follow-up F14)

Backlog
